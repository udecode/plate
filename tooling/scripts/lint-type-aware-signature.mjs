import { createHash } from 'node:crypto';

import {
  collectNormalizedIdentifiers,
  collectPatternNames,
  getParser,
  hasAnyTypeQuery,
  hasRealAmbientDeclaration,
  jsxComponentReturnKind,
  normalizeNode,
  paramsExplicitlyTyped,
  readGitBlob,
  readGitBlobsBatch,
} from './lint-type-aware-ast.mjs';
import { LINTABLE_FILE_RE } from './lint-type-aware-units.mjs';
import { parseSourceAst } from './vnext-esbuild.mjs';

export { hasRealAmbientDeclaration, readGitBlob, readGitBlobsBatch };

const JS_LIKE_RE = /\.[cm]?jsx?$/u;
const JSDOC_TYPE_TAG_RE =
  /\/\*\*[\s\S]*?@(?:type|typedef|param|returns?|template|satisfies|callback|overload|enum|import)\b/u;

const EXPORT_TYPES = new Set([
  'ExportAllDeclaration',
  'ExportDefaultDeclaration',
  'ExportNamedDeclaration',
]);

const OPAQUE_TOP_LEVEL_TYPES = new Set([
  'TSExportAssignment',
  'TSImportEqualsDeclaration',
  'TSModuleDeclaration',
  'TSNamespaceExportDeclaration',
]);

const topLevelDeclaredNames = (stmt) => {
  const names = new Set();
  if (
    stmt.type === 'FunctionDeclaration' ||
    stmt.type === 'ClassDeclaration' ||
    stmt.type === 'TSTypeAliasDeclaration' ||
    stmt.type === 'TSInterfaceDeclaration' ||
    stmt.type === 'TSEnumDeclaration' ||
    stmt.type === 'TSDeclareFunction'
  ) {
    if (stmt.id?.name) names.add(stmt.id.name);
    return names;
  }
  if (stmt.type === 'VariableDeclaration') {
    for (const decl of stmt.declarations ?? []) {
      collectPatternNames(decl.id, names);
    }
    return names;
  }
  return null;
};

const expandoAssignmentRootName = (stmt) => {
  if (
    stmt.type !== 'ExpressionStatement' ||
    stmt.expression?.type !== 'AssignmentExpression'
  ) {
    return null;
  }
  let cur = stmt.expression.left;
  if (cur?.type !== 'MemberExpression') return null;
  while (cur?.type === 'MemberExpression') cur = cur.object;
  return cur?.type === 'Identifier' ? cur.name : null;
};

/**
 * Computes a fail-closed structural fingerprint of a module's exported TypeScript
 * surface. Keeps exported declarations plus only non-exported top-level
 * declarations and expando assignments reachable from them, stripping bodies of
 * explicitly typed functions/JSX components and explicitly typed variable
 * initializers. Returns null if the file cannot be parsed cleanly.
 */
const collectExportReachable = (ast, isTsx) => {
  const imports = [];
  const entries = [];
  let hasOpaque = false;

  for (let i = 0; i < ast.program.body.length; i += 1) {
    const stmt = ast.program.body[i];
    if (stmt.type === 'ImportDeclaration') {
      imports.push(stmt);
      continue;
    }
    if (OPAQUE_TOP_LEVEL_TYPES.has(stmt.type)) {
      hasOpaque = true;
      entries.push({ always: true, index: i, names: null, stmt });
      continue;
    }
    if (EXPORT_TYPES.has(stmt.type)) {
      entries.push({ always: true, index: i, names: null, stmt });
      continue;
    }
    const declared = topLevelDeclaredNames(stmt);
    if (declared) {
      entries.push({ always: false, index: i, names: declared, stmt });
      continue;
    }
    const expandoRoot = expandoAssignmentRootName(stmt);
    if (expandoRoot) {
      entries.push({
        always: false,
        index: i,
        names: new Set([expandoRoot]),
        stmt,
      });
    }
  }

  const keptByIndex = new Map();
  const seenNames = new Set();
  const nameQueue = [];
  const keepEntry = (entry) => {
    if (keptByIndex.has(entry.index)) return;
    const normalized = normalizeNode(entry.stmt, isTsx);
    keptByIndex.set(entry.index, normalized);
    const ids = new Set();
    collectNormalizedIdentifiers(normalized, ids);
    for (const name of ids) {
      if (seenNames.has(name)) continue;
      seenNames.add(name);
      nameQueue.push(name);
    }
  };

  for (const entry of entries) {
    if (hasOpaque || entry.always) keepEntry(entry);
  }
  if (!hasOpaque) {
    const entriesByName = new Map();
    for (const entry of entries) {
      if (entry.always) continue;
      for (const name of entry.names) {
        const list = entriesByName.get(name);
        if (list) list.push(entry);
        else entriesByName.set(name, [entry]);
      }
    }
    for (const name of nameQueue) {
      const candidates = entriesByName.get(name);
      if (!candidates) continue;
      for (const entry of candidates) keepEntry(entry);
    }
  }

  const statements = [...keptByIndex.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, normalized]) => normalized);
  return { hasOpaque, imports, seenNames, statements };
};

export const computeExportSignature = (source, filePath, root) => {
  if (JS_LIKE_RE.test(filePath) && JSDOC_TYPE_TAG_RE.test(source)) {
    return null;
  }
  const parser = getParser(root);
  if (!parser) return null;
  let ast;
  try {
    ast = parseSourceAst(parser, source, filePath, { attachComment: false });
  } catch {
    return null;
  }
  const isTsx = filePath.endsWith('.tsx') || filePath.endsWith('.jsx');
  const { imports, statements } = collectExportReachable(ast, isTsx);
  const bodyJson = JSON.stringify(statements);
  const usedImports = [];
  for (const stmt of imports) {
    if ((stmt.specifiers?.length ?? 0) === 0) {
      usedImports.push(['side-effect', stmt.source?.value ?? '']);
      continue;
    }
    const kept = stmt.specifiers.filter(
      (spec) =>
        spec.local?.name && bodyJson.includes(`"name":"${spec.local.name}"`)
    );
    if (kept.length > 0) {
      usedImports.push({
        importKind: stmt.importKind ?? 'value',
        source: stmt.source?.value,
        specifiers: kept.map((spec) => [
          spec.type,
          spec.importKind ?? 'value',
          spec.local?.name,
          spec.imported?.name ?? spec.imported?.value ?? null,
        ]),
      });
    }
  }
  return JSON.stringify({ statements, usedImports });
};

const isExplicitlyTypedExport = (stmt, isTsx, importedFromOther) => {
  if (stmt.type === 'ExportAllDeclaration') return false;
  if (stmt.type === 'ExportNamedDeclaration') {
    if (stmt.source) return true;
    const decl = stmt.declaration;
    if (!decl) {
      return (
        (stmt.specifiers?.length ?? 0) > 0 &&
        stmt.specifiers.every(
          (spec) => spec.local?.name && importedFromOther.has(spec.local.name)
        )
      );
    }
    if (
      decl.type === 'TSTypeAliasDeclaration' ||
      decl.type === 'TSInterfaceDeclaration' ||
      decl.type === 'TSEnumDeclaration'
    ) {
      return true;
    }
    if (decl.type === 'FunctionDeclaration') {
      return Boolean(
        decl.returnType ||
        (isTsx &&
          paramsExplicitlyTyped(decl.params) &&
          jsxComponentReturnKind(decl))
      );
    }
    if (decl.type === 'VariableDeclaration') {
      return decl.declarations.every((d) => {
        if (d.id?.typeAnnotation) return true;
        const { init } = d;
        if (
          init &&
          (init.type === 'ArrowFunctionExpression' ||
            init.type === 'FunctionExpression')
        ) {
          return Boolean(
            init.returnType ||
            (isTsx &&
              paramsExplicitlyTyped(init.params) &&
              jsxComponentReturnKind(init))
          );
        }
        return false;
      });
    }
    return false;
  }
  if (stmt.type === 'ExportDefaultDeclaration') {
    const decl = stmt.declaration;
    if (
      decl?.type === 'FunctionDeclaration' ||
      decl?.type === 'FunctionExpression' ||
      decl?.type === 'ArrowFunctionExpression'
    ) {
      return Boolean(
        decl.returnType ||
        (isTsx &&
          paramsExplicitlyTyped(decl.params) &&
          jsxComponentReturnKind(decl))
      );
    }
    return false;
  }
  return false;
};

/**
 * Returns true (fail-closed) when a changed target imported by `importerPath`
 * could affect `importerPath`'s exported TypeScript surface.
 */
export const importerLeaksTargetIntoExports = ({
  importerPath,
  importerSource,
  matchesSpec,
  root,
}) => {
  if (!LINTABLE_FILE_RE.test(importerPath)) return true;
  const isJs = JS_LIKE_RE.test(importerPath);
  if (isJs && JSDOC_TYPE_TAG_RE.test(importerSource)) return true;
  const parser = getParser(root);
  if (!parser) return true;
  let ast;
  try {
    ast = parseSourceAst(parser, importerSource, importerPath, {
      attachComment: false,
    });
  } catch {
    return true;
  }
  const isTsx = importerPath.endsWith('.tsx') || importerPath.endsWith('.jsx');
  const importedFromTarget = new Set();
  const importedFromOther = new Set();
  for (const stmt of ast.program.body) {
    if (stmt.type === 'ImportDeclaration') {
      const source = stmt.source?.value;
      if (typeof source === 'string') {
        const bucket = matchesSpec(source)
          ? importedFromTarget
          : importedFromOther;
        for (const spec of stmt.specifiers ?? []) {
          if (spec.local?.name) bucket.add(spec.local.name);
        }
      }
    }
  }
  if (isJs) {
    for (const stmt of ast.program.body) {
      if (
        EXPORT_TYPES.has(stmt.type) &&
        stmt.source?.value &&
        matchesSpec(stmt.source.value)
      ) {
        return true;
      }
    }
    const { hasOpaque, seenNames, statements } = collectExportReachable(
      ast,
      isTsx
    );
    if (hasOpaque) return true;
    if (statements.length === 0) return false;
    for (const localName of importedFromTarget) {
      if (seenNames.has(localName)) return true;
    }
    return false;
  }
  const normalizedExports = [];
  for (const stmt of ast.program.body) {
    if (!EXPORT_TYPES.has(stmt.type)) continue;
    if (stmt.source?.value && matchesSpec(stmt.source.value)) return true;
    if (!isExplicitlyTypedExport(stmt, isTsx, importedFromOther)) return true;
    const normalized = normalizeNode(stmt, isTsx);
    if (hasAnyTypeQuery(normalized)) return true;
    normalizedExports.push(normalized);
  }
  const exportJson = JSON.stringify(normalizedExports);
  for (const localName of importedFromTarget) {
    if (exportJson.includes(`"name":"${localName}"`)) return true;
  }
  return false;
};

export const computeExportSignatureHash = (source, filePath, root) => {
  if (!LINTABLE_FILE_RE.test(filePath)) return null;
  const sig = computeExportSignature(source, filePath, root);
  if (sig === null) return null;
  return createHash('sha256').update(sig).digest('hex');
};

/**
 * Returns true only when both the previous version (via cached export signature
 * hash or readable git blob) and current version of `filePath` have identical
 * fail-closed export signatures.
 */
export const hasUnchangedExportSignature = ({
  curSource,
  filePath,
  prevBlobCache = null,
  prevExportSig = null,
  prevHash,
  root,
}) => {
  if (!LINTABLE_FILE_RE.test(filePath)) return false;
  if (typeof prevExportSig === 'string' && prevExportSig.length === 64) {
    const curSigHash = computeExportSignatureHash(curSource, filePath, root);
    return curSigHash !== null && curSigHash === prevExportSig;
  }
  const prevSource =
    prevBlobCache !== null
      ? (prevBlobCache.get(prevHash) ?? null)
      : readGitBlob(root, prevHash);
  if (prevSource === null) return false;
  const prevSig = computeExportSignature(prevSource, filePath, root);
  if (prevSig === null) return false;
  const curSig = computeExportSignature(curSource, filePath, root);
  return curSig !== null && prevSig === curSig;
};
