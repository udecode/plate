import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { parse } from '@babel/parser';

import {
  compareStrings,
  exportAliasPattern,
  identifierPattern,
  isExternalSpecifier,
} from './release-utils.mjs';

const namedExportBlockPattern = /\bexport\s*\{([^}]*)\}/g;
const directNamedExportPattern =
  /\bexport\s+(?:async\s+)?(?:const|function|class|let|var)\s+([A-Za-z_$][\w$]*)/g;
const exportStarFromPattern = /\bexport\s+\*\s+from\s+['"]([^'"]+)['"]/g;
const exportStarAsPattern =
  /\bexport\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+['"][^'"]+['"]/g;
const hasModuleKeywordPattern = /\b(?:import|export|require)\b/u;
const needsDeepAstWalkPattern =
  /\b(?:import\s*\(|require\s*\(|declare\s+module\b)/u;
const STATIC_DECLARATION_TYPES = new Set([
  'ExportAllDeclaration',
  'ExportNamedDeclaration',
  'ImportDeclaration',
]);
const SKIP_AST_KEYS = new Set([
  'end',
  'extra',
  'innerComments',
  'leadingComments',
  'loc',
  'start',
  'trailingComments',
]);

export function parseRuntimeExportNames(source, filePath, seen = new Set()) {
  const names = new Set();
  if (filePath) seen.add(filePath);

  for (const match of source.matchAll(namedExportBlockPattern)) {
    for (const item of match[1].split(',')) {
      const tokens = item.trim().split(exportAliasPattern);
      const name = tokens.at(-1)?.trim();

      if (name && name !== 'default' && identifierPattern.test(name)) {
        names.add(name);
      }
    }
  }

  for (const match of source.matchAll(directNamedExportPattern)) {
    names.add(match[1]);
  }

  for (const match of source.matchAll(exportStarAsPattern)) {
    names.add(match[1]);
  }

  if (filePath) {
    const baseDir = dirname(filePath);
    for (const match of source.matchAll(exportStarFromPattern)) {
      const specifier = match[1];
      if (!specifier.startsWith('.')) continue;
      const target = resolve(baseDir, specifier);
      if (seen.has(target) || !existsSync(target)) continue;
      for (const name of parseRuntimeExportNames(
        readFileSync(target, 'utf-8'),
        target,
        seen
      )) {
        names.add(name);
      }
    }
  }

  return [...names].sort(compareStrings);
}

function collectAstImportSpecifiers(source, plugins = []) {
  if (!hasModuleKeywordPattern.test(source)) return [];

  const root = parse(source, {
    plugins,
    sourceType: 'module',
  });
  const imports = new Set();

  for (const statement of root.program.body) {
    if (
      STATIC_DECLARATION_TYPES.has(statement.type) &&
      statement.source?.type === 'StringLiteral'
    ) {
      imports.add(statement.source.value);
    }
  }

  if (needsDeepAstWalkPattern.test(source)) {
    const visit = (node) => {
      if (!node || typeof node !== 'object') return;

      if (
        STATIC_DECLARATION_TYPES.has(node.type) &&
        node.source?.type === 'StringLiteral'
      ) {
        imports.add(node.source.value);
      } else if (
        node.type === 'CallExpression' &&
        node.callee?.type === 'Import' &&
        node.arguments?.[0]?.type === 'StringLiteral'
      ) {
        imports.add(node.arguments[0].value);
      } else if (
        node.type === 'CallExpression' &&
        node.callee?.type === 'Identifier' &&
        node.callee.name === 'require' &&
        node.arguments?.[0]?.type === 'StringLiteral'
      ) {
        imports.add(node.arguments[0].value);
      } else if (
        node.type === 'ImportExpression' &&
        node.source?.type === 'StringLiteral'
      ) {
        imports.add(node.source.value);
      } else if (
        node.type === 'TSImportType' &&
        (node.argument?.type === 'StringLiteral' ||
          node.source?.type === 'StringLiteral')
      ) {
        imports.add((node.argument ?? node.source).value);
      }

      for (const key in node) {
        if (SKIP_AST_KEYS.has(key)) continue;
        const value = node[key];
        if (Array.isArray(value)) {
          for (const item of value) visit(item);
        } else if (value && typeof value === 'object') {
          visit(value);
        }
      }
    };

    visit(root.program);
  }

  return [...imports].sort(compareStrings);
}

const dtsFallbackPattern = /\bdeclare\s+module\b|\brequire\s*\(/u;
const dtsFromPattern =
  /\b(?:import|export)\b[^;'"]*\bfrom\s*(['"])([^'"\\\n]+)\1/gu;
const dtsBareImportPattern = /(?:^|[;\n}])\s*import\s*(['"])([^'"\\\n]+)\1/gu;
const dtsImportTypePattern =
  /\bimport\s*\(\s*(['"])([^'"\\\n]+)\1\s*(?:,|\))/gu;

let jsTranspiler = null;

function getJsTranspiler() {
  if (!globalThis.Bun?.Transpiler) return null;
  jsTranspiler ??= new globalThis.Bun.Transpiler({ loader: 'js' });
  return jsTranspiler;
}

function stripShebang(source) {
  if (!source.startsWith('#!')) return source;
  const newline = source.indexOf('\n');
  return newline === -1 ? '' : source.slice(newline + 1);
}

function stripDtsComments(source) {
  let out = '';
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const start = i;
      i += 1;
      while (i < len && source[i] !== ch) {
        if (
          source[i] === '\\' ||
          (ch === '`' && source[i] === '$' && source[i + 1] === '{') ||
          (ch !== '`' && source[i] === '\n')
        ) {
          return null;
        }
        i += 1;
      }
      if (i >= len) return null;
      i += 1;
      const literal = source.slice(start, i);
      if (/\b(?:import|export|from|require)\b/u.test(literal)) return null;
      out += ch === '`' ? ' "" ' : literal;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      let closed = false;
      while (i + 1 < len) {
        if (source[i] === '*' && source[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) return null;
      out += ' ';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function collectImportSpecifiers(source) {
  if (!hasModuleKeywordPattern.test(source)) return [];
  const transpiler = getJsTranspiler();
  if (transpiler) {
    try {
      const scanned = transpiler.scanImports(stripShebang(source));
      if (scanned.length === 0) return [];
      const imports = new Set();
      for (const entry of scanned) {
        if (entry?.path) imports.add(entry.path);
      }
      return [...imports].sort(compareStrings);
    } catch {
      // Fall back to @babel/parser on unusual syntax.
    }
  }
  return collectAstImportSpecifiers(source);
}

export function collectDeclarationImportSpecifiers(source) {
  if (!hasModuleKeywordPattern.test(source)) return [];
  const stripped = stripDtsComments(source);
  if (stripped !== null && !dtsFallbackPattern.test(stripped)) {
    const imports = new Set();
    for (const match of stripped.matchAll(dtsFromPattern)) {
      imports.add(match[2]);
    }
    for (const match of stripped.matchAll(dtsBareImportPattern)) {
      imports.add(match[2]);
    }
    for (const match of stripped.matchAll(dtsImportTypePattern)) {
      imports.add(match[2]);
    }
    return [...imports].sort(compareStrings);
  }
  return collectAstImportSpecifiers(source, ['typescript']);
}

export function collectExternalImports(source) {
  return collectImportSpecifiers(source).filter(isExternalSpecifier);
}

export function readFileImportSpecifiers(
  filePath,
  kind,
  specifierCache,
  source
) {
  const cacheKey = `${kind}:${filePath}`;
  if (specifierCache?.has(cacheKey)) {
    return specifierCache.get(cacheKey);
  }
  const text = source ?? readFileSync(filePath, 'utf-8');
  const specifiers =
    kind === 'types'
      ? collectDeclarationImportSpecifiers(text)
      : collectImportSpecifiers(text);
  specifierCache?.set(cacheKey, specifiers);
  return specifiers;
}

export function collectPackedRuntimeImports(files, predicate) {
  const imports = new Set();

  for (const file of files) {
    if (!file.path.endsWith('.js')) continue;
    const specifiers =
      file.runtimeSpecifiers ?? collectImportSpecifiers(file.source);
    for (const specifier of specifiers) {
      if (predicate(specifier)) imports.add(specifier);
    }
  }

  return [...imports].sort(compareStrings);
}
