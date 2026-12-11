import { readFileSync } from 'node:fs';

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

export function parseRuntimeExportNames(source) {
  const names = new Set();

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

  return [...names].sort(compareStrings);
}

function collectAstImportSpecifiers(source, plugins = []) {
  const root = parse(source, {
    plugins,
    sourceType: 'module',
  });
  const imports = new Set();

  const visit = (node) => {
    if (!node || typeof node !== 'object') return;

    if (
      (node.type === 'ImportDeclaration' ||
        node.type === 'ExportNamedDeclaration' ||
        node.type === 'ExportAllDeclaration') &&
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
      node.argument?.type === 'StringLiteral'
    ) {
      imports.add(node.argument.value);
    }

    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else visit(value);
    }
  };

  visit(root);
  return [...imports].sort(compareStrings);
}

export function collectImportSpecifiers(source) {
  return collectAstImportSpecifiers(source);
}

export function collectDeclarationImportSpecifiers(source) {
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
