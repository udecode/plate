import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { REPO_ROOT } from './lint-type-aware-units.mjs';
import { parseSourceAst, resolveAstParserStrict } from './vnext-esbuild.mjs';

const GIT_BLOB_SHA_RE = /^[0-9a-f]{40}$/u;
const SKIP_KEYS = new Set([
  'comments',
  'end',
  'extra',
  'innerComments',
  'leadingComments',
  'loc',
  'start',
  'tokens',
  'trailingComments',
]);

let cachedParser = null;
const getParser = (root) => {
  if (!cachedParser) {
    cachedParser =
      resolveAstParserStrict(root) ?? resolveAstParserStrict(REPO_ROOT);
  }
  return cachedParser;
};

const classifyJsxReturnExpr = (expr) => {
  if (!expr) return 'undef';
  if (expr.type === 'JSXElement' || expr.type === 'JSXFragment') return 'jsx';
  if (expr.type === 'NullLiteral') return 'null';
  if (expr.type === 'ParenthesizedExpression') {
    return classifyJsxReturnExpr(expr.expression);
  }
  if (expr.type === 'ConditionalExpression') {
    const left = classifyJsxReturnExpr(expr.consequent);
    const right = classifyJsxReturnExpr(expr.alternate);
    if (
      left === 'other' ||
      right === 'other' ||
      left === 'undef' ||
      right === 'undef'
    ) {
      return 'other';
    }
    return left === right ? left : 'jsx|null';
  }
  return 'other';
};

const jsxComponentReturnKind = (fn) => {
  if (fn.async || fn.generator) return null;
  if (fn.body?.type !== 'BlockStatement') {
    const kind = classifyJsxReturnExpr(fn.body);
    return kind === 'other' || kind === 'undef' ? null : kind;
  }
  const kinds = new Set();
  let pure = true;
  const walk = (node) => {
    if (!pure || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression' ||
      node.type === 'ClassMethod' ||
      node.type === 'ObjectMethod'
    ) {
      return;
    }
    if (node.type === 'ReturnStatement') {
      const kind = classifyJsxReturnExpr(node.argument);
      if (kind === 'other' || kind === 'undef') {
        pure = false;
        return;
      }
      for (const part of kind.split('|')) kinds.add(part);
      return;
    }
    for (const key in node) {
      if (SKIP_KEYS.has(key)) continue;
      const val = node[key];
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(fn.body.body);
  if (!pure || kinds.size === 0) return null;
  const last = fn.body.body.at(-1);
  const mayFallThrough =
    !last ||
    (last.type !== 'ReturnStatement' && last.type !== 'ThrowStatement');
  if (mayFallThrough) kinds.add('undef');
  return [...kinds].sort((a, b) => a.localeCompare(b)).join('|');
};

const paramsExplicitlyTyped = (params) =>
  (params ?? []).every((param) => {
    const target =
      param.type === 'AssignmentPattern'
        ? param.left
        : param.type === 'RestElement'
          ? param.argument
          : param;
    return Boolean(target?.typeAnnotation);
  });

const normalizeNode = (node, isTsx) => {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    return node.map((item) => normalizeNode(item, isTsx));
  }
  const { type } = node;
  if (
    type === 'FunctionDeclaration' ||
    type === 'FunctionExpression' ||
    type === 'ArrowFunctionExpression'
  ) {
    if (node.returnType) {
      return {
        async: Boolean(node.async),
        body: '__EXPLICIT_RETURN__',
        generator: Boolean(node.generator),
        id: node.id?.name ?? null,
        params: normalizeNode(node.params, isTsx),
        returnType: normalizeNode(node.returnType, isTsx),
        type,
        typeParameters: normalizeNode(node.typeParameters, isTsx),
      };
    }
    if (isTsx && paramsExplicitlyTyped(node.params)) {
      const returnKind = jsxComponentReturnKind(node);
      if (returnKind) {
        return {
          body: `__JSX_${returnKind}__`,
          id: node.id?.name ?? null,
          params: normalizeNode(node.params, isTsx),
          type,
          typeParameters: normalizeNode(node.typeParameters, isTsx),
        };
      }
    }
  }
  const out = {};
  for (const key in node) {
    if (SKIP_KEYS.has(key)) continue;
    out[key] = normalizeNode(node[key], isTsx);
  }
  return out;
};

/**
 * Computes a fail-closed structural fingerprint of a module's exported TypeScript
 * surface. Only strips bodies of functions/arrows with an explicit return type
 * annotation or provably JSX/null-returning TSX components with typed params.
 * Returns null if the file cannot be parsed cleanly.
 */
export const computeExportSignature = (source, filePath, root) => {
  const parser = getParser(root);
  if (!parser) return null;
  let ast;
  try {
    ast = parseSourceAst(parser, source, filePath, { attachComment: false });
  } catch {
    return null;
  }
  const isTsx = filePath.endsWith('.tsx') || filePath.endsWith('.jsx');
  const statements = [];
  const imports = [];
  for (const stmt of ast.program.body) {
    if (stmt.type === 'ImportDeclaration') {
      imports.push(stmt);
      continue;
    }
    statements.push(normalizeNode(stmt, isTsx));
  }
  const bodyJson = JSON.stringify(statements);
  const usedImports = [];
  for (const stmt of imports) {
    // Keep side-effect imports and any import whose local binding appears
    // outside stripped bodies.
    if ((stmt.specifiers?.length ?? 0) === 0) {
      usedImports.push({ sideEffect: true, source: stmt.source?.value });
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

export const readGitBlob = (root, blobSha) => {
  if (!GIT_BLOB_SHA_RE.test(blobSha)) return null;
  const opts = {
    cwd: root,
    encoding: 'utf-8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  };
  try {
    return execFileSync('git', ['cat-file', 'blob', blobSha], opts);
  } catch {
    if (!existsSync(path.join(root, '.git-private'))) return null;
    try {
      return execFileSync(
        'git',
        ['--git-dir=.git-private', 'cat-file', 'blob', blobSha],
        opts
      );
    } catch {
      return null;
    }
  }
};

const EXPORT_TYPES = new Set([
  'ExportAllDeclaration',
  'ExportDefaultDeclaration',
  'ExportNamedDeclaration',
]);

const hasAnyTypeQuery = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some(hasAnyTypeQuery);
  if (node.type === 'TSTypeQuery') return true;
  for (const key in node) {
    if (SKIP_KEYS.has(key)) continue;
    if (hasAnyTypeQuery(node[key])) return true;
  }
  return false;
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
  if (!/\.[cm]?tsx?$/u.test(importerPath)) return true;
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
  const normalizedExports = [];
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
      continue;
    }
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

/**
 * Returns true only when `prevHash` is a readable git blob and both the previous
 * and current versions of `filePath` have identical fail-closed export signatures.
 */
export const hasUnchangedExportSignature = ({
  curSource,
  filePath,
  prevHash,
  root,
}) => {
  if (!/\.[cm]?tsx?$/u.test(filePath)) return false;
  const prevSource = readGitBlob(root, prevHash);
  if (prevSource === null) return false;
  const prevSig = computeExportSignature(prevSource, filePath, root);
  if (prevSig === null) return false;
  const curSig = computeExportSignature(curSource, filePath, root);
  return curSig !== null && prevSig === curSig;
};
