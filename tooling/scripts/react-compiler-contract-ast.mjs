import { createRequire } from 'node:module';

import {
  auditRenderStateReads,
  RENDER_STATE_READ,
} from './react-compiler-contract-state-reads.mjs';

export { RENDER_STATE_READ };

export const registryRoot = 'apps/www/src/registry/';
export const copiedUiRoot = 'apps/www/src/registry/components/editor/';
export const registryHooksRoot = 'apps/www/src/registry/hooks/';

const functionTypes = new Set([
  'ArrowFunctionExpression',
  'ClassMethod',
  'FunctionDeclaration',
  'FunctionExpression',
  'ObjectMethod',
]);
const skippedKeys = new Set(['comments', 'errors', 'extra', 'loc', 'tokens']);

let cachedBabelParse = null;
const getBabelParse = () => {
  if (!cachedBabelParse) {
    const require = createRequire(import.meta.url);
    cachedBabelParse = require('@babel/parser').parse;
  }
  return cachedBabelParse;
};

export const isStaticRenderer = (file) =>
  file.endsWith('-static.tsx') || file.endsWith('-shell.tsx');

export const parseReactSource = (source, file) =>
  getBabelParse()(source, {
    errorRecovery: false,
    plugins: ['decorators-legacy', 'importAttributes', 'jsx', 'typescript'],
    sourceFilename: file,
    sourceType: 'unambiguous',
  });

export const getMemberName = (node) => {
  if (
    node?.type !== 'MemberExpression' &&
    node?.type !== 'OptionalMemberExpression'
  ) {
    return undefined;
  }
  if (!node.computed && node.property.type === 'Identifier') {
    return node.property.name;
  }
  if (node.computed && node.property.type === 'StringLiteral') {
    return node.property.value;
  }

  return undefined;
};

export const unwrapExpression = (node) => {
  let current = node;

  while (
    current &&
    (current.type === 'TSAsExpression' ||
      current.type === 'TSInstantiationExpression' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'TypeCastExpression')
  ) {
    current = current.expression;
  }

  return current;
};

export const walk = (node, visit) => {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') visit(node);

  for (const key in node) {
    if (skippedKeys.has(key)) continue;
    const value = node[key];
    if (!value || typeof value !== 'object') continue;
    if (Array.isArray(value)) {
      for (const child of value) walk(child, visit);
    } else {
      walk(value, visit);
    }
  }
};

export const createIssue = (file, node, reason) => ({
  column: node?.loc?.start.column === undefined ? 1 : node.loc.start.column + 1,
  file,
  line: node?.loc?.start.line ?? 1,
  reason,
});

export const collectNoMemoLineRanges = (source, file) => {
  if (!source.includes('use no memo') && !source.includes('use no forget')) {
    return [];
  }
  const ast = parseReactSource(source, file);
  const ranges = [];
  if (
    ast.program?.directives?.some(
      (d) =>
        d.value?.value === 'use no memo' || d.value?.value === 'use no forget'
    )
  ) {
    return [[1, Number.POSITIVE_INFINITY]];
  }
  walk(ast, (node) => {
    const directives = node.body?.directives;
    if (
      Array.isArray(directives) &&
      directives.some(
        (d) =>
          d.value?.value === 'use no memo' || d.value?.value === 'use no forget'
      ) &&
      node.loc
    ) {
      ranges.push([node.loc.start.line, node.loc.end.line]);
    }
  });
  return ranges;
};

const stateReadHelpers = {
  createIssue,
  functionTypes,
  getMemberName,
  skippedKeys,
  unwrapExpression,
};

export function auditRegistryReactSource(source, file = 'fixture.tsx') {
  if (!file.startsWith(registryRoot)) return [];

  const hasUnicodeEscape = source.includes('\\u');
  const mayHaveMemo =
    hasUnicodeEscape || (source.includes('memo') && source.includes('react'));
  const mayHaveDisplayName = hasUnicodeEscape || source.includes('displayName');
  const checkStateReads =
    file.startsWith(copiedUiRoot) && !isStaticRenderer(file);
  const mayHaveStateRead =
    checkStateReads &&
    (hasUnicodeEscape ||
      source.includes('read') ||
      (source.includes('plugin') && source.includes('api')) ||
      source.includes('get'));

  if (!mayHaveMemo && !mayHaveDisplayName && !mayHaveStateRead) {
    return [];
  }

  const ast = parseReactSource(source, file);
  const namespaces = new Set();
  const memoBindings = new Set();
  const variableDeclarations = [];
  const handleDeclarations = [];
  const callNodes = [];
  const displayNameNodes = [];

  walk(ast, (node) => {
    if (
      mayHaveMemo &&
      node.type === 'ImportDeclaration' &&
      node.source.value === 'react'
    ) {
      for (const specifier of node.specifiers) {
        if (
          specifier.type === 'ImportDefaultSpecifier' ||
          specifier.type === 'ImportNamespaceSpecifier'
        ) {
          namespaces.add(specifier.local.name);
        }
        if (
          specifier.type === 'ImportSpecifier' &&
          (specifier.imported.name ?? specifier.imported.value) === 'memo'
        ) {
          memoBindings.add(specifier.local.name);
        }
      }
      return;
    }

    if (node.type === 'VariableDeclarator' && node.init) {
      if (mayHaveMemo && node.id.type === 'Identifier') {
        variableDeclarations.push(node);
      }
      if (
        mayHaveStateRead &&
        !functionTypes.has(unwrapExpression(node.init).type)
      ) {
        handleDeclarations.push(node);
      }
      return;
    }

    if (mayHaveMemo && node.type === 'CallExpression') {
      callNodes.push(node);
      return;
    }

    if (
      mayHaveDisplayName &&
      node.type === 'AssignmentExpression' &&
      getMemberName(unwrapExpression(node.left)) === 'displayName'
    ) {
      displayNameNodes.push(node);
    }
  });

  const issues = [];
  if (mayHaveMemo && (namespaces.size > 0 || memoBindings.size > 0)) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const declaration of variableDeclarations) {
        const init = unwrapExpression(declaration.init);
        if (init?.type === 'Identifier' && namespaces.has(init.name)) {
          changed ||= !namespaces.has(declaration.id.name);
          namespaces.add(declaration.id.name);
        }
        if (
          (init?.type === 'Identifier' && memoBindings.has(init.name)) ||
          (init?.type === 'MemberExpression' &&
            getMemberName(init) === 'memo' &&
            unwrapExpression(init.object)?.type === 'Identifier' &&
            namespaces.has(unwrapExpression(init.object).name))
        ) {
          changed ||= !memoBindings.has(declaration.id.name);
          memoBindings.add(declaration.id.name);
        }
      }
    }

    for (const node of callNodes) {
      const callee = unwrapExpression(node.callee);
      const isMemoBinding =
        callee?.type === 'Identifier' && memoBindings.has(callee.name);
      const object =
        callee?.type === 'MemberExpression'
          ? unwrapExpression(callee.object)
          : undefined;
      const isMemoMember =
        callee?.type === 'MemberExpression' &&
        getMemberName(callee) === 'memo' &&
        object?.type === 'Identifier' &&
        namespaces.has(object.name);

      if (isMemoBinding || isMemoMember) {
        issues.push(
          createIssue(
            file,
            node,
            'copied registry components rely on React Compiler and must not use manual memoization'
          )
        );
      }
    }
  }

  for (const node of displayNameNodes) {
    issues.push(
      createIssue(
        file,
        node,
        'copied registry components must use named functions instead of displayName assignments'
      )
    );
  }

  if (mayHaveStateRead) {
    issues.push(
      ...auditRenderStateReads(
        ast,
        source,
        file,
        handleDeclarations,
        stateReadHelpers
      )
    );
  }

  return issues;
}
