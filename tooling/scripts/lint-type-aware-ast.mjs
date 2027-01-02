import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { AMBIENT_TYPE_RE } from './lint-type-aware-generated.mjs';
import { REPO_ROOT } from './lint-type-aware-units.mjs';
import { parseSourceAst, resolveAstParserStrict } from './vnext-esbuild.mjs';

const GIT_BLOB_SHA_RE = /^[0-9a-f]{40}$/u;

export const SKIP_KEYS = new Set([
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

const BOOLEAN_BINARY_OPS = new Set([
  '!=',
  '!==',
  '<',
  '<=',
  '==',
  '===',
  '>',
  '>=',
  'in',
  'instanceof',
]);

let cachedParser = null;
export const getParser = (root) => {
  if (!cachedParser) {
    cachedParser =
      resolveAstParserStrict(root) ?? resolveAstParserStrict(REPO_ROOT);
  }
  return cachedParser;
};

const BATCH_OBJECT_RE = /^[0-9a-f]{40,64} (\S+) (\d+)$/u;

const runCatFileBatch = (root, args, shas) => {
  const found = new Map();
  if (shas.length === 0) return found;
  const result = spawnSync('git', args, {
    cwd: root,
    input: `${shas.join('\n')}\n`,
    maxBuffer: 128 * 1024 * 1024,
  });
  if (result.error || result.status !== 0 || !result.stdout) return found;
  const buf = result.stdout;
  let offset = 0;
  for (const sha of shas) {
    const nl = buf.indexOf(0x0a, offset);
    if (nl === -1) break;
    const header = buf.subarray(offset, nl).toString('utf-8');
    offset = nl + 1;
    const match = BATCH_OBJECT_RE.exec(header);
    if (!match) continue;
    const size = Number(match[2]);
    if (match[1] === 'blob') {
      found.set(sha, buf.subarray(offset, offset + size).toString('utf-8'));
    }
    offset += size + 1;
  }
  return found;
};

export const readGitBlobsBatch = (root, blobShas) => {
  const unique = [
    ...new Set(
      blobShas.filter(
        (sha) => typeof sha === 'string' && GIT_BLOB_SHA_RE.test(sha)
      )
    ),
  ];
  if (unique.length === 0) return new Map();
  const found = runCatFileBatch(root, ['cat-file', '--batch'], unique);
  const missing = unique.filter((sha) => !found.has(sha));
  if (missing.length > 0 && existsSync(path.join(root, '.git-private'))) {
    const privateFound = runCatFileBatch(
      root,
      ['--git-dir=.git-private', 'cat-file', '--batch'],
      missing
    );
    for (const [sha, content] of privateFound) found.set(sha, content);
  }
  return found;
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

export const hasAnyTypeQuery = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some(hasAnyTypeQuery);
  if (node.type === 'TSTypeQuery') return true;
  for (const key in node) {
    if (SKIP_KEYS.has(key)) continue;
    if (hasAnyTypeQuery(node[key])) return true;
  }
  return false;
};

const isGuaranteedBooleanExpr = (expr) => {
  if (!expr) return false;
  if (expr.type === 'BooleanLiteral') return true;
  if (expr.type === 'UnaryExpression' && expr.operator === '!') return true;
  if (
    expr.type === 'BinaryExpression' &&
    BOOLEAN_BINARY_OPS.has(expr.operator)
  ) {
    return true;
  }
  if (expr.type === 'ParenthesizedExpression') {
    return isGuaranteedBooleanExpr(expr.expression);
  }
  if (
    expr.type === 'LogicalExpression' &&
    (expr.operator === '&&' || expr.operator === '||')
  ) {
    return (
      isGuaranteedBooleanExpr(expr.left) && isGuaranteedBooleanExpr(expr.right)
    );
  }
  return false;
};

const classifyJsxReturnExpr = (expr) => {
  if (!expr) return 'undef';
  if (expr.type === 'JSXElement' || expr.type === 'JSXFragment') return 'jsx';
  if (expr.type === 'NullLiteral') return 'null';
  if (expr.type === 'ParenthesizedExpression') {
    return classifyJsxReturnExpr(expr.expression);
  }
  if (expr.type === 'LogicalExpression' && expr.operator === '&&') {
    if (!isGuaranteedBooleanExpr(expr.left)) return 'other';
    const right = classifyJsxReturnExpr(expr.right);
    if (right === 'other' || right === 'undef') return 'other';
    return right === 'null' ? 'bool|null' : 'bool|jsx';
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
    return left === right ? left : `${left}|${right}`;
  }
  return 'other';
};

export const jsxComponentReturnKind = (fn) => {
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

export const paramsExplicitlyTyped = (params) =>
  (params ?? []).every((param) => {
    const target =
      param.type === 'AssignmentPattern'
        ? param.left
        : param.type === 'RestElement'
          ? param.argument
          : param;
    return Boolean(target?.typeAnnotation);
  });

export const normalizeNode = (node, isTsx) => {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    return node.map((item) => normalizeNode(item, isTsx));
  }
  const { type } = node;
  if (
    type === 'VariableDeclarator' &&
    node.id?.typeAnnotation &&
    !hasAnyTypeQuery(node.id.typeAnnotation)
  ) {
    return {
      definite: Boolean(node.definite),
      id: normalizeNode(node.id, isTsx),
      init: '__EXPLICIT_TYPE_INIT__',
      type,
    };
  }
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

export const collectPatternNames = (node, out) => {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'Identifier' && node.name) {
    out.add(node.name);
    return;
  }
  if (node.type === 'RestElement') {
    collectPatternNames(node.argument, out);
    return;
  }
  if (node.type === 'AssignmentPattern') {
    collectPatternNames(node.left, out);
    return;
  }
  if (node.type === 'ArrayPattern') {
    for (const el of node.elements ?? []) collectPatternNames(el, out);
    return;
  }
  if (node.type === 'ObjectPattern') {
    for (const prop of node.properties ?? []) {
      collectPatternNames(
        prop.type === 'RestElement' ? prop.argument : prop.value,
        out
      );
    }
  }
};

export const hasRealAmbientDeclaration = (source, filePath, root) => {
  if (!AMBIENT_TYPE_RE.test(source)) return false;
  const parser = getParser(root);
  if (!parser) return true;
  let ast;
  try {
    ast = parseSourceAst(parser, source, filePath, { attachComment: false });
  } catch {
    return true;
  }
  for (const stmt of ast.program.body) {
    if (
      stmt.type === 'TSModuleDeclaration' &&
      (stmt.global || stmt.declare || stmt.id?.type === 'StringLiteral')
    ) {
      return true;
    }
    if (
      (stmt.type === 'ExportNamedDeclaration' ||
        stmt.type === 'ExportDefaultDeclaration') &&
      stmt.declaration?.type === 'TSModuleDeclaration'
    ) {
      return true;
    }
  }
  return false;
};

export const collectNormalizedIdentifiers = (node, out) => {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectNormalizedIdentifiers(item, out);
    return;
  }
  if (
    (node.type === 'Identifier' || node.type === 'JSXIdentifier') &&
    typeof node.name === 'string'
  ) {
    out.add(node.name);
  } else if (typeof node.id === 'string' && node.id) {
    out.add(node.id);
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      collectNormalizedIdentifiers(val, out);
    }
  }
};
