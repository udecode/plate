#!/usr/bin/env node
// Source-based TypeScript typecheck gate for Markdown/MDX code fences across
// English content/docs/**/*.mdx and skills/plate/**/*.md.
//
// Splits syntax errors from type diagnostics via @typescript/typescript6 before
// batch-compiling all parseable fences as .tsx with workspace source paths,
// apps/www tsconfig aliases + node_modules resolution, per-page preludes,
// checked-in ambient snippet bindings, and a shrink-only finding-baseline.mjs
// baseline (including shrink-only pseudo-fence and legacy-fence caps).
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  CODE_FENCE_LANGS,
  hasLegacyFirstLineComment,
  isLegacyCodeFence,
  parseFenceMeta,
} from './doc-fence-meta.mjs';
import { enforceBaseline, groupFindings } from './finding-baseline.mjs';

export { CODE_FENCE_LANGS, parseFenceMeta };

const require = createRequire(import.meta.url);
const ts = require('@typescript/typescript6');

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
);
export const BASELINE_PATH = 'tooling/config/doc-code-typecheck-baseline.json';
export const AMBIENT_DECLS_PATH = 'tooling/config/doc-code-ambient.d.ts';
export const DOC_CODE_RULES = [
  'legacy-fence',
  'pseudo-fence',
  'pseudo-meta',
  'syntax',
  'type',
];

const SKIPPED_DOC_DIRS = new Set(['changelog', 'releases']);
const AMBIENT_NAMES = [
  'React',
  'doc',
  'documentValue',
  'editor',
  'state',
  'tx',
  'value',
];
const FILE_DIAGNOSTIC_RE = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/u;
const GLOBAL_DIAGNOSTIC_RE = /^error (TS\d+): (.*)$/u;

const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const toPosix = (p) => p.split(path.sep).join('/');

export function extractDocCodeFences(source, file) {
  const lines = source.split(/\r?\n/u);
  let startIndex = 0;
  if (lines[0] === '---') {
    const closeIndex = lines.indexOf('---', 1);
    if (closeIndex !== -1) startIndex = closeIndex + 1;
  }

  const fences = [];
  let open = null;

  const pushFence = (entry) => {
    if (!CODE_FENCE_LANGS.has(entry.lang)) return;
    const code = entry.lines.join('\n');
    const metaInfo = parseFenceMeta(entry.meta);
    fences.push({
      code,
      file,
      index: fences.length,
      isLegacy: isLegacyCodeFence(entry.meta, code),
      isLegacyByComment: !metaInfo.isLegacy && hasLegacyFirstLineComment(code),
      isPseudo: metaInfo.isPseudo,
      isV53: metaInfo.isV53,
      lang: entry.lang,
      meta: entry.meta,
      openLine: entry.openLine,
      pseudoReason: metaInfo.pseudoReason,
      startLine: entry.startLine,
    });
  };

  for (let i = startIndex; i < lines.length; i += 1) {
    const line = lines[i];
    if (open) {
      const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(line);
      if (
        closeMatch &&
        closeMatch[1].startsWith(open.char) &&
        closeMatch[1].length >= open.len
      ) {
        pushFence(open);
        open = null;
      } else {
        open.lines.push(line);
      }
      continue;
    }

    const openMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/u.exec(line);
    if (
      openMatch &&
      (!openMatch[1].startsWith('`') || !openMatch[2].includes('`'))
    ) {
      const info = openMatch[2].trim();
      const firstSpace = info.search(/\s/u);
      const lang = (
        firstSpace === -1 ? info : info.slice(0, firstSpace)
      ).toLowerCase();
      const meta = firstSpace === -1 ? '' : info.slice(firstSpace + 1).trim();
      open = {
        char: openMatch[1][0],
        lang,
        len: openMatch[1].length,
        lines: [],
        meta,
        openLine: i + 1,
        startLine: i + 2,
      };
    }
  }

  if (open) pushFence(open);
  return fences;
}

function collectFiles(root) {
  const results = [];

  const walkDocs = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      compareStrings(a.name, b.name)
    )) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DOC_DIRS.has(entry.name)) walkDocs(full);
      } else if (
        entry.isFile() &&
        entry.name.endsWith('.mdx') &&
        !entry.name.endsWith('.cn.mdx')
      ) {
        results.push(toPosix(path.relative(root, full)));
      }
    }
  };

  const walkSkills = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      compareStrings(a.name, b.name)
    )) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkSkills(full);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push(toPosix(path.relative(root, full)));
      }
    }
  };

  walkDocs(path.join(root, 'content/docs'));
  walkSkills(path.join(root, 'skills/plate'));
  return results.sort(compareStrings);
}

function collectBindingNamesFromPattern(nameNode, out) {
  if (!nameNode) return;
  if (ts.isIdentifier(nameNode)) {
    out.push(nameNode.text);
    return;
  }
  if (
    ts.isObjectBindingPattern(nameNode) ||
    ts.isArrayBindingPattern(nameNode)
  ) {
    for (const elem of nameNode.elements) {
      if (ts.isBindingElement(elem)) {
        collectBindingNamesFromPattern(elem.name, out);
      }
    }
  }
}

function collectStatementBindings(stmt, sf) {
  const names = [];
  if (ts.isImportDeclaration(stmt) && stmt.importClause) {
    if (stmt.importClause.name) names.push(stmt.importClause.name.text);
    const bindings = stmt.importClause.namedBindings;
    if (bindings) {
      if (ts.isNamespaceImport(bindings)) {
        names.push(bindings.name.text);
      } else if (ts.isNamedImports(bindings)) {
        for (const elem of bindings.elements) {
          names.push(elem.name.text);
        }
      }
    }
    return names;
  }

  if (ts.isVariableStatement(stmt)) {
    for (const decl of stmt.declarationList.declarations) {
      collectBindingNamesFromPattern(decl.name, names);
    }
    return names;
  }

  if (
    (ts.isFunctionDeclaration(stmt) ||
      ts.isClassDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isEnumDeclaration(stmt)) &&
    stmt.name &&
    ts.isIdentifier(stmt.name)
  ) {
    names.push(stmt.name.text);
    return names;
  }

  void sf;
  return names;
}

function collectTopLevelBoundNames(sf) {
  const bound = new Set();
  for (const stmt of sf.statements) {
    for (const name of collectStatementBindings(stmt, sf)) {
      bound.add(name);
    }
  }
  return bound;
}

function stripExportModifiers(text) {
  return text
    .replace(/^\s*export\s+default\s+/u, '')
    .replace(
      /^\s*export\s+(?=(?:async\s+)?(?:const|let|var|function|class|interface|type|enum|abstract|declare)\b)/u,
      ''
    );
}

function collectLocalBoundNames(stmt, topLevelBindings) {
  const local = new Set(topLevelBindings);
  const walk = (node) => {
    if (ts.isParameter(node) || ts.isVariableDeclaration(node)) {
      const names = [];
      collectBindingNamesFromPattern(node.name, names);
      for (const name of names) local.add(name);
    } else if (
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isClassDeclaration(node) ||
        ts.isClassExpression(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      local.add(node.name.text);
    } else if (ts.isCatchClause(node) && node.variableDeclaration) {
      const names = [];
      collectBindingNamesFromPattern(node.variableDeclaration.name, names);
      for (const name of names) local.add(name);
    }
    ts.forEachChild(node, walk);
  };
  walk(stmt);
  return local;
}

function isPropertyLikeName(node) {
  const { parent } = node;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return true;
  }
  if (ts.isQualifiedName(parent) && parent.right === node) return true;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true;
  return (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isEnumMember(parent) ||
      ts.isJsxAttribute(parent)) &&
    parent.name === node
  );
}

function collectStatementReferences(stmt, bindings) {
  const local = collectLocalBoundNames(stmt, bindings);
  const refs = new Set();
  const walk = (node) => {
    if (
      ts.isIdentifier(node) &&
      !local.has(node.text) &&
      !isPropertyLikeName(node)
    ) {
      refs.add(node.text);
    }
    ts.forEachChild(node, walk);
  };
  walk(stmt);
  return [...refs];
}

function extractPreludeEntries(sf) {
  const entries = [];
  for (const stmt of sf.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const specifier = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (!clause) continue;
      const isTypeOnly = clause.phaseModifier === ts.SyntaxKind.TypeKeyword;
      const defaultName = clause.name?.text ?? null;
      let namespaceName = null;
      const named = [];
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          namespaceName = clause.namedBindings.name.text;
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const elem of clause.namedBindings.elements) {
            named.push({
              isTypeOnly: Boolean(elem.isTypeOnly),
              local: elem.name.text,
              property: elem.propertyName ? elem.propertyName.text : null,
            });
          }
        }
      }
      entries.push({
        defaultName,
        isTypeOnly,
        kind: 'import',
        named,
        namespaceName,
        specifier,
      });
      continue;
    }

    if (
      ts.isVariableStatement(stmt) ||
      ts.isFunctionDeclaration(stmt) ||
      ts.isClassDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isEnumDeclaration(stmt)
    ) {
      const bindings = collectStatementBindings(stmt, sf);
      if (bindings.length === 0) continue;
      const rawText = stmt.getText(sf);
      const cleaned = stripExportModifiers(rawText);
      entries.push({
        bindings,
        kind: 'decl',
        references: collectStatementReferences(stmt, bindings),
        text: cleaned,
      });
    }
  }
  return entries;
}

function buildPrelude(priorEntries, currentBound, ambientImportPath) {
  const lines = [];
  const emittedBound = new Set(currentBound);
  // Names declared by the current fence (or transitively dropped because they
  // depended on one) cannot be referenced safely by earlier prelude statements.
  const excludedNames = new Set(currentBound);

  for (const entry of priorEntries) {
    if (entry.kind === 'import') {
      const useDefault =
        entry.defaultName && !emittedBound.has(entry.defaultName)
          ? entry.defaultName
          : null;
      const useNamespace =
        entry.namespaceName && !emittedBound.has(entry.namespaceName)
          ? entry.namespaceName
          : null;
      const useNamed = entry.named.filter(
        (item) => !emittedBound.has(item.local)
      );

      if (!useDefault && !useNamespace && useNamed.length === 0) continue;

      if (useDefault) emittedBound.add(useDefault);
      if (useNamespace) emittedBound.add(useNamespace);
      for (const item of useNamed) emittedBound.add(item.local);

      const parts = [];
      if (useDefault) parts.push(useDefault);
      if (useNamespace) {
        parts.push(`* as ${useNamespace}`);
      } else if (useNamed.length > 0) {
        const specText = useNamed
          .map((item) => {
            const prefix = !entry.isTypeOnly && item.isTypeOnly ? 'type ' : '';
            return item.property
              ? `${prefix}${item.property} as ${item.local}`
              : `${prefix}${item.local}`;
          })
          .join(', ');
        parts.push(`{ ${specText} }`);
      }

      const typePrefix = entry.isTypeOnly ? 'type ' : '';
      lines.push(
        `import ${typePrefix}${parts.join(', ')} from ${JSON.stringify(entry.specifier)};`
      );
      continue;
    }

    if (entry.bindings.some((name) => emittedBound.has(name))) {
      if (entry.bindings.some((name) => excludedNames.has(name))) {
        for (const name of entry.bindings) excludedNames.add(name);
      }
      continue;
    }
    if (entry.references.some((name) => excludedNames.has(name))) {
      for (const name of entry.bindings) excludedNames.add(name);
      continue;
    }
    for (const name of entry.bindings) emittedBound.add(name);
    lines.push(entry.text);
  }

  const ambientBindings = AMBIENT_NAMES.filter(
    (name) => !emittedBound.has(name)
  );
  if (ambientBindings.length > 0 && ambientImportPath) {
    lines.push(
      `import { ${ambientBindings.join(', ')} } from ${JSON.stringify(ambientImportPath)};`
    );
  }

  if (lines.length === 0) {
    return { preludeLineCount: 0, text: '' };
  }
  const text = `${lines.join('\n')}\n`;
  return {
    preludeLineCount: text.split('\n').length - 1,
    text,
  };
}

function hasModuleSyntax(sf) {
  return sf.statements.some(
    (stmt) =>
      ts.isImportDeclaration(stmt) ||
      ts.isExportDeclaration(stmt) ||
      ts.isExportAssignment(stmt) ||
      (ts.canHaveModifiers(stmt) &&
        ts
          .getModifiers(stmt)
          ?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
  );
}

function loadPathsFromTsconfig(configPath, out) {
  if (!existsSync(configPath)) return;
  const raw = JSON.parse(readFileSync(configPath, 'utf-8'));
  const configDir = path.dirname(configPath);
  for (const [key, targets] of Object.entries(
    raw.compilerOptions?.paths ?? {}
  )) {
    if (!Array.isArray(targets)) continue;
    out[key] = targets.map((target) =>
      toPosix(path.resolve(configDir, target))
    );
  }
}

export function loadWorkspacePaths(root) {
  const wwwSrc = toPosix(path.join(root, 'apps/www/src'));
  const registryRoot = toPosix(path.join(root, 'apps/www/src/registry'));
  const paths = {};

  // 1. Load all aliases from apps/www/tsconfig.json (including site-registry
  // overrides for toolbar, tooltip, context-menu, dropdown-menu, etc.).
  const wwwTsconfigPath = path.join(root, 'apps/www/tsconfig.json');
  const wwwPaths = {};
  loadPathsFromTsconfig(wwwTsconfigPath, wwwPaths);
  Object.assign(paths, wwwPaths);

  // Project `@/registry/components/editor/<name>` site-registry overrides onto
  // `@/components/editor/<name>` as well, since user-facing docs import from
  // `@/components/editor/...`.
  const registryEditorPrefix = '@/registry/components/editor/';
  for (const [key, targets] of Object.entries(wwwPaths)) {
    if (key.startsWith(registryEditorPrefix) && !key.includes('*')) {
      const rest = key.slice(registryEditorPrefix.length);
      paths[`@/components/editor/${rest}`] = [
        ...targets,
        `${registryRoot}/components/editor/${rest}`,
      ];
    }
  }

  // 2. Overlay live workspace source paths for platejs / platejs/* so fences
  // compile directly against packages/platejs/src without requiring dist/.
  loadPathsFromTsconfig(
    path.join(root, 'tooling/config/tsconfig.type-tests.json'),
    paths
  );

  // 3. Wildcard fallbacks for copied registry imports in docs.
  paths['@/components/editor/*'] = [`${registryRoot}/components/editor/*`];
  paths['@/components/*'] = [
    `${wwwSrc}/components/*`,
    `${registryRoot}/components/*`,
  ];
  paths['@/registry/*'] = [`${registryRoot}/*`];
  paths['@/*'] = [`${wwwSrc}/*`];

  return paths;
}

function ensureWwwNodeModulesLink(cacheDir, resolvedRoot) {
  const wwwNodeModules = path.join(resolvedRoot, 'apps/www/node_modules');
  const linkPath = path.join(cacheDir, 'node_modules');

  if (!existsSync(wwwNodeModules)) {
    try {
      lstatSync(linkPath);
      unlinkSync(linkPath);
    } catch {
      // Nothing to remove.
    }
    return;
  }

  try {
    const stat = lstatSync(linkPath);
    if (stat.isSymbolicLink() && readlinkSync(linkPath) === wwwNodeModules) {
      return;
    }
    rmSync(linkPath, { force: true, recursive: true });
  } catch {
    // Link does not exist yet.
  }

  symlinkSync(wwwNodeModules, linkPath, 'dir');
}

function writeIfChanged(filePath, content) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  if (existsSync(filePath)) {
    try {
      if (readFileSync(filePath, 'utf-8') === content) return false;
    } catch {
      // Overwrite unreadable file.
    }
  }
  writeFileSync(filePath, content);
  return true;
}

function pruneStaleFiles(dir, keepFiles) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      pruneStaleFiles(full, keepFiles);
      if (readdirSync(full).length === 0) {
        rmSync(full, { force: true, recursive: true });
      }
    } else if (!keepFiles.has(full)) {
      rmSync(full, { force: true });
    }
  }
}

function normalizeMessage(message, root, cacheDir) {
  const posixRoot = toPosix(root);
  const posixCache = toPosix(cacheDir);
  return message
    .split(posixCache)
    .join('<cache>')
    .split(cacheDir)
    .join('<cache>')
    .split(posixRoot)
    .join('<repo>')
    .split(root)
    .join('<repo>')
    .replace(/\s+/gu, ' ')
    .trim();
}

// TypeScript switches between base error codes and "Did you mean" twin codes
// when an unrelated export or object key is added nearby. Map twins to their
// canonical base code so harmless source additions cannot break baselined docs.
const CANONICAL_TYPE_CODE = {
  TS2551: 'TS2339',
  TS2552: 'TS2304',
  TS2561: 'TS2353',
  TS2724: 'TS2305',
  TS2820: 'TS2322',
};

function makeFindingIdentity(code, lineText, message) {
  return `${code} | ${lineText.trim()} | ${message}`;
}

function makeTypeFindingIdentity(code, lineText) {
  const canonicalCode = CANONICAL_TYPE_CODE[code] ?? code;
  return `${canonicalCode} | ${lineText.trim()}`;
}

export function groupDocFindings(findings) {
  const emptyRules = Object.fromEntries(
    DOC_CODE_RULES.map((rule) => [rule, {}])
  );
  return {
    ...emptyRules,
    ...groupFindings(findings),
  };
}

function resolveTscBinary(root) {
  const candidates = [
    path.join(root, 'node_modules/.bin/tsc'),
    path.join(DEFAULT_ROOT, 'node_modules/.bin/tsc'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return 'tsc';
}

export function checkDocCodeTypecheck({
  ambientPath,
  cacheDir,
  cold = false,
  pathsOverride,
  root = DEFAULT_ROOT,
  tscBinary,
} = {}) {
  const startedAt = performance.now();
  const resolvedRoot = realpathSync(path.resolve(root));
  const resolvedCacheDir = cacheDir
    ? path.resolve(cacheDir)
    : path.join(resolvedRoot, '.tmp/doc-code-typecheck');
  const fencesDir = path.join(resolvedCacheDir, 'fences');
  const buildInfoPath = path.join(
    resolvedCacheDir,
    'doc-code-typecheck.tsbuildinfo'
  );

  if (cold && existsSync(resolvedCacheDir)) {
    const nmLink = path.join(resolvedCacheDir, 'node_modules');
    try {
      lstatSync(nmLink);
      unlinkSync(nmLink);
    } catch {
      // No symlink present.
    }
    rmSync(resolvedCacheDir, { force: true, recursive: true });
  }
  const mode = existsSync(buildInfoPath) ? 'warm' : 'cold';
  mkdirSync(fencesDir, { recursive: true });
  if (!pathsOverride) {
    ensureWwwNodeModulesLink(resolvedCacheDir, resolvedRoot);
  }

  const resolvedAmbient = ambientPath
    ? path.resolve(ambientPath)
    : existsSync(path.join(resolvedRoot, AMBIENT_DECLS_PATH))
      ? path.join(resolvedRoot, AMBIENT_DECLS_PATH)
      : null;
  const ambientImportPath = resolvedAmbient
    ? toPosix(resolvedAmbient).replace(/\.d\.ts$/u, '')
    : null;

  const files = collectFiles(resolvedRoot);
  const legacyFenceFindings = [];
  const pseudoFenceFindings = [];
  const pseudoFindings = [];
  const syntaxFindings = [];
  const typeFindings = [];
  const emittedMap = new Map();
  const keepFiles = new Set();

  let totalFences = 0;
  let parseableFences = 0;
  let pseudoCount = 0;
  let legacyCount = 0;

  for (const relFile of files) {
    const absFile = path.join(resolvedRoot, relFile);
    const source = readFileSync(absFile, 'utf-8');
    const sourceLines = source.split(/\r?\n/u);
    const fences = extractDocCodeFences(source, relFile);
    const pagePreludeEntries = [];

    for (const fence of fences) {
      totalFences += 1;

      if (fence.isPseudo) {
        const lineText = sourceLines[fence.openLine - 1] ?? '';
        if (!fence.pseudoReason) {
          const message =
            'Code fence marked `pseudo` must declare a non-empty `reason="..."`.';
          pseudoFindings.push({
            code: 'PSEUDO_NO_REASON',
            file: relFile,
            identity: makeFindingIdentity(
              'PSEUDO_NO_REASON',
              lineText,
              message
            ),
            line: fence.openLine,
            message,
            rule: 'pseudo-meta',
          });
        } else {
          pseudoCount += 1;
          pseudoFenceFindings.push({
            code: 'PSEUDO_FENCE',
            file: relFile,
            identity: lineText.trim(),
            line: fence.openLine,
            message: `Pseudo code fence (${fence.pseudoReason})`,
            rule: 'pseudo-fence',
          });
        }
        continue;
      }

      if (fence.isLegacy) {
        legacyCount += 1;
        const lineText = sourceLines[fence.openLine - 1] ?? '';
        const firstCodeLine = fence.code
          .split(/\r?\n/u)
          .find((l) => l.trim().length > 0);
        const identity =
          fence.isLegacyByComment && firstCodeLine
            ? `${lineText.trim()} | ${firstCodeLine.trim()}`
            : lineText.trim();
        legacyFenceFindings.push({
          code: 'LEGACY_FENCE',
          file: relFile,
          identity,
          line: fence.openLine,
          message: 'Legacy v53/legacy code fence exemption',
          rule: 'legacy-fence',
        });
        continue;
      }

      const virtualFileName = `${relFile}#fence-${fence.index}.tsx`;
      const sf = ts.createSourceFile(
        virtualFileName,
        fence.code,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
      );

      if (sf.parseDiagnostics.length > 0) {
        for (const diag of sf.parseDiagnostics) {
          const pos =
            typeof diag.start === 'number'
              ? sf.getLineAndCharacterOfPosition(diag.start)
              : { character: 0, line: 0 };
          const origLine = fence.startLine + pos.line;
          const lineText = sourceLines[origLine - 1] ?? '';
          const code = `TS${diag.code}`;
          const message = normalizeMessage(
            ts.flattenDiagnosticMessageText(diag.messageText, ' '),
            resolvedRoot,
            resolvedCacheDir
          );
          syntaxFindings.push({
            code,
            column: pos.character + 1,
            file: relFile,
            identity: makeFindingIdentity(code, lineText, message),
            line: origLine,
            message,
            rule: 'syntax',
          });
        }
        continue;
      }

      parseableFences += 1;
      const currentBound = collectTopLevelBoundNames(sf);
      const { preludeLineCount, text: preludeText } = buildPrelude(
        pagePreludeEntries,
        currentBound,
        ambientImportPath
      );
      const moduleFooter = hasModuleSyntax(sf) ? '' : '\nexport {};\n';
      const emittedContent = `${preludeText}${fence.code}${moduleFooter}`;

      const safeStem = relFile.replace(/[^A-Za-z0-9/_.-]/gu, '_');
      const emittedPath = path.join(
        fencesDir,
        `${safeStem}__fence_${String(fence.index).padStart(3, '0')}.tsx`
      );
      writeIfChanged(emittedPath, emittedContent);
      keepFiles.add(emittedPath);

      emittedMap.set(toPosix(emittedPath), {
        fence,
        preludeLineCount,
        sourceLines,
      });

      pagePreludeEntries.push(...extractPreludeEntries(sf));
    }
  }

  pruneStaleFiles(fencesDir, keepFiles);

  let compileMs = 0;
  if (emittedMap.size > 0) {
    const paths = pathsOverride ?? loadWorkspacePaths(resolvedRoot);
    const tsconfig = {
      compilerOptions: {
        allowJs: true,
        allowSyntheticDefaultImports: true,
        esModuleInterop: true,
        incremental: true,
        isolatedModules: true,
        jsx: 'react-jsx',
        lib: ['ESNext', 'DOM', 'DOM.Iterable'],
        module: 'ESNext',
        moduleResolution: 'bundler',
        noEmit: true,
        noUncheckedSideEffectImports: false,
        noUnusedLocals: false,
        noUnusedParameters: false,
        paths,
        resolveJsonModule: true,
        skipLibCheck: true,
        strict: true,
        target: 'ESNext',
        tsBuildInfoFile: './doc-code-typecheck.tsbuildinfo',
        types: existsSync(path.join(resolvedRoot, 'node_modules/@types/node'))
          ? ['node']
          : [],
      },
      include: [
        ...(resolvedAmbient ? [toPosix(resolvedAmbient)] : []),
        './fences/**/*.tsx',
      ],
    };
    writeIfChanged(
      path.join(resolvedCacheDir, 'tsconfig.json'),
      `${JSON.stringify(tsconfig, null, 2)}\n`
    );

    const compileStart = performance.now();
    const tsc = tscBinary ?? resolveTscBinary(resolvedRoot);
    const run = spawnSync(
      tsc,
      ['-p', path.join(resolvedCacheDir, 'tsconfig.json'), '--pretty', 'false'],
      {
        cwd: resolvedRoot,
        encoding: 'utf-8',
        maxBuffer: 128 * 1024 * 1024,
      }
    );
    compileMs = Math.round(performance.now() - compileStart);

    const stdout = run.stdout ?? '';
    const stderr = run.stderr ?? '';
    const combinedOutput = [stdout, stderr].filter(Boolean).join('\n');

    if (run.error) {
      throw new Error(`Failed to execute ${tsc}: ${run.error.message}`);
    }
    if (run.signal) {
      throw new Error(
        `TypeScript compiler terminated by signal ${run.signal}${combinedOutput ? `:\n${combinedOutput.slice(0, 2000)}` : ''}`
      );
    }
    if (stderr.trim().length > 0) {
      throw new Error(
        `TypeScript compiler wrote to stderr (exit ${run.status}):\n${stderr.trim().slice(0, 2000)}`
      );
    }

    const externalDiagnostics = [];
    const unrecognizedLines = [];
    let parsedDiagnostics = 0;
    let inDiagnostic = false;

    for (const rawLine of stdout.split(/\r?\n/u)) {
      if (rawLine.trim().length === 0) {
        inDiagnostic = false;
        continue;
      }

      const globalMatch = GLOBAL_DIAGNOSTIC_RE.exec(rawLine);
      if (globalMatch) {
        inDiagnostic = true;
        externalDiagnostics.push(rawLine.trim());
        continue;
      }

      const match = FILE_DIAGNOSTIC_RE.exec(rawLine);
      if (match) {
        inDiagnostic = true;
        const [, rawFile, rawLineNum, rawColNum, code, rawMessage] = match;
        const diagFull = path.resolve(resolvedRoot, rawFile);
        const absDiagPath = toPosix(
          existsSync(diagFull) ? realpathSync(diagFull) : diagFull
        );
        const meta = emittedMap.get(absDiagPath);
        if (!meta) {
          externalDiagnostics.push(rawLine.trim());
          continue;
        }

        parsedDiagnostics += 1;

        const emittedLine = Number(rawLineNum);
        if (emittedLine <= meta.preludeLineCount) continue;

        const fenceRelativeLine = emittedLine - meta.preludeLineCount;
        const fenceLineCount = meta.fence.code.split('\n').length;
        if (fenceRelativeLine > fenceLineCount) continue;

        const origLine = meta.fence.startLine + fenceRelativeLine - 1;
        const lineText = meta.sourceLines[origLine - 1] ?? '';
        const message = normalizeMessage(
          rawMessage,
          resolvedRoot,
          resolvedCacheDir
        );
        typeFindings.push({
          code,
          column: Number(rawColNum),
          file: meta.fence.file,
          identity: makeTypeFindingIdentity(code, lineText),
          line: origLine,
          message,
          rule: 'type',
        });
        continue;
      }

      if (inDiagnostic && /^\s+/u.test(rawLine)) {
        continue;
      }

      inDiagnostic = false;
      unrecognizedLines.push(rawLine);
    }

    if (unrecognizedLines.length > 0) {
      throw new Error(
        `TypeScript compiler emitted ${unrecognizedLines.length} unrecognized stdout line(s) (exit ${run.status}):\n${unrecognizedLines.slice(0, 30).join('\n')}`
      );
    }
    if (externalDiagnostics.length > 0) {
      throw new Error(
        `TypeScript compiler reported ${externalDiagnostics.length} diagnostic(s) outside generated doc fences:\n${externalDiagnostics.slice(0, 30).join('\n')}`
      );
    }
    if (run.status !== 0 && parsedDiagnostics === 0) {
      throw new Error(
        `TypeScript compiler exited with status ${run.status} and produced 0 diagnostics${combinedOutput ? `:\n${combinedOutput.slice(0, 2000)}` : ''}`
      );
    }
  }

  const findings = [
    ...legacyFenceFindings,
    ...pseudoFenceFindings,
    ...pseudoFindings,
    ...syntaxFindings,
    ...typeFindings,
  ];
  const grouped = groupDocFindings(findings);
  const totalMs = Math.round(performance.now() - startedAt);

  return {
    compileMs,
    fileCount: files.length,
    findings,
    grouped,
    legacyCount,
    legacyFenceFindings,
    mode,
    parseableFences,
    pseudoCount,
    pseudoFenceFindings,
    pseudoFindings,
    syntaxFindings,
    totalFences,
    totalMs,
    typeFindings,
    v53Count: legacyCount,
  };
}

function formatReport(result) {
  const lines = [];
  if (result.pseudoFindings.length > 0) {
    lines.push(`Pseudo-meta findings (${result.pseudoFindings.length}):`);
    for (const f of result.pseudoFindings.slice(0, 50)) {
      lines.push(`  ${f.file}:${f.line}: [${f.code}] ${f.message}`);
    }
  }
  if (result.pseudoFenceFindings.length > 0) {
    lines.push(`Pseudo fences (${result.pseudoFenceFindings.length}):`);
    for (const f of result.pseudoFenceFindings.slice(0, 50)) {
      lines.push(`  ${f.file}:${f.line}: ${f.identity}`);
    }
  }
  if (result.legacyFenceFindings.length > 0) {
    lines.push(`Legacy v53 fences (${result.legacyFenceFindings.length}):`);
    for (const f of result.legacyFenceFindings.slice(0, 50)) {
      lines.push(`  ${f.file}:${f.line}: ${f.identity}`);
    }
  }
  if (result.syntaxFindings.length > 0) {
    lines.push(`Syntax findings (${result.syntaxFindings.length}):`);
    for (const f of result.syntaxFindings.slice(0, 50)) {
      lines.push(`  ${f.file}:${f.line}:${f.column}: [${f.code}] ${f.message}`);
    }
  }
  if (result.typeFindings.length > 0) {
    lines.push(`Type findings (${result.typeFindings.length}):`);
    for (const f of result.typeFindings.slice(0, 50)) {
      lines.push(`  ${f.file}:${f.line}:${f.column}: [${f.code}] ${f.message}`);
    }
  }
  return lines.join('\n');
}

export function runDocCodeTypecheck({
  ambientPath,
  base,
  cacheDir,
  cold = false,
  mode = 'check',
  pathsOverride,
  root = DEFAULT_ROOT,
  tscBinary,
} = {}) {
  const result = checkDocCodeTypecheck({
    ambientPath,
    cacheDir,
    cold,
    pathsOverride,
    root,
    tscBinary,
  });

  if (mode === 'init') {
    mkdirSync(path.dirname(path.join(root, BASELINE_PATH)), {
      recursive: true,
    });
  }
  const exitCode = enforceBaseline({
    base,
    file: BASELINE_PATH,
    found: result.grouped,
    lowerCommand: 'node tooling/scripts/check-doc-code-typecheck.mjs --lower',
    mode,
    newFindingsHelp:
      'Fix each new doc/skill code fence error (and never grow pseudo/legacy exemptions or doc-code-typecheck-baseline.json).',
    root,
    rules: DOC_CODE_RULES,
  });

  return { exitCode, result };
}

function main(argv = process.argv.slice(2)) {
  const noBaseline = argv.includes('--no-baseline');
  const cold = argv.includes('--cold');
  const json = argv.includes('--json');
  const mode = argv.includes('--init')
    ? 'init'
    : argv.includes('--lower')
      ? 'lower'
      : argv.includes('--light')
        ? 'light'
        : 'check';

  if (json || noBaseline) {
    const result = checkDocCodeTypecheck({ cold, root: DEFAULT_ROOT });
    const timingLine = `[doc-code-typecheck] mode=${result.mode} files=${result.fileCount} fences=${result.totalFences} parseable=${result.parseableFences} syntax=${result.syntaxFindings.length} type=${result.typeFindings.length} pseudo=${result.pseudoCount} legacy=${result.legacyCount} pseudoErrors=${result.pseudoFindings.length} compile=${result.compileMs}ms total=${result.totalMs}ms`;

    if (json) {
      console.info(
        JSON.stringify(
          {
            compileMs: result.compileMs,
            fileCount: result.fileCount,
            legacyCount: result.legacyCount,
            mode: result.mode,
            parseableFences: result.parseableFences,
            pseudoCount: result.pseudoCount,
            pseudoErrors: result.pseudoFindings.length,
            syntaxErrors: result.syntaxFindings.length,
            totalFences: result.totalFences,
            totalMs: result.totalMs,
            typeErrors: result.typeFindings.length,
          },
          null,
          2
        )
      );
      return result.findings.length === 0 ? 0 : 1;
    }

    console.info(timingLine);
    if (result.findings.length > 0) {
      console.error(formatReport(result));
      console.error(
        `[doc-code-typecheck] failed with ${result.findings.length} finding(s) (--no-baseline).`
      );
      return 1;
    }
    console.info(
      '[doc-code-typecheck] passed with 0 findings (--no-baseline).'
    );
    return 0;
  }

  const { exitCode, result } = runDocCodeTypecheck({
    cold,
    mode,
    root: DEFAULT_ROOT,
  });
  console.info(
    `[doc-code-typecheck] mode=${result.mode} files=${result.fileCount} fences=${result.totalFences} parseable=${result.parseableFences} syntax=${result.syntaxFindings.length} type=${result.typeFindings.length} pseudo=${result.pseudoCount} legacy=${result.legacyCount} pseudoErrors=${result.pseudoFindings.length} compile=${result.compileMs}ms total=${result.totalMs}ms`
  );
  return exitCode;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main();
}
