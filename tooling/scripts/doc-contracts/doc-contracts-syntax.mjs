import { readFileSync } from 'node:fs';
import { sep } from 'node:path';

import { parse } from '@babel/parser';

const codeFenceLanguages = new Set([
  'javascript',
  'js',
  'jsx',
  'ts',
  'tsx',
  'typescript',
]);
const whitespacePattern = /\s+/;
const SKIPPED_AST_KEYS = new Set([
  'comments',
  'end',
  'errors',
  'extra',
  'loc',
  'start',
  'tokens',
]);
const TYPED_WRAPPER_TYPES = new Set([
  'TSAsExpression',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'TypeCastExpression',
]);

export const compareStrings = (left, right) => {
  if (left < right) return -1;
  if (left > right) return 1;

  return 0;
};

export const toPosixPath = (filePath) => filePath.split(sep).join('/');

const getLineNumber = (source, offset) =>
  source.slice(0, offset).split('\n').length;

export const createIssue = (file, fence, node, reason) => ({
  column: node.loc?.start.column === undefined ? 1 : node.loc.start.column + 1,
  file,
  line: fence.line + (node.loc?.start.line ?? 1) - 1,
  reason,
});

export const parseSourceModule = (filePath) =>
  parse(readFileSync(filePath, 'utf-8'), {
    plugins: ['jsx', 'typescript'],
    sourceType: 'module',
  });

const parseCodeFence = (code, { jsx = true } = {}) =>
  parse(code, {
    allowAwaitOutsideFunction: true,
    allowReturnOutsideFunction: true,
    errorRecovery: false,
    plugins: [
      'decorators-legacy',
      'explicitResourceManagement',
      'importAttributes',
      ...(jsx ? ['jsx'] : []),
      'typescript',
    ],
    sourceType: 'unambiguous',
  });

// TypeScript reads `<Type>value` as an assertion only when JSX is off.
export const parseFence = ({ code, language }) => {
  try {
    return parseCodeFence(code);
  } catch (error) {
    if (language !== 'ts' && language !== 'typescript') throw error;

    return parseCodeFence(code, { jsx: false });
  }
};

export const extractJavaScriptCodeFences = (source) => {
  const fences = [];
  let opening;
  const addFence = (end) => {
    if (!codeFenceLanguages.has(opening.language)) return;
    const { codeStart, language, meta } = opening;
    fences.push({
      code: source.slice(codeStart, end),
      codeStart,
      language,
      line: getLineNumber(source, codeStart),
      meta,
    });
  };

  for (const match of source.matchAll(/[^\r\n]*(?:\r?\n|$)/g)) {
    const line = match[0].replace(/\r?\n$/, '');

    if (opening) {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (
        closing &&
        closing[1].startsWith(opening.marker[0]) &&
        closing[1].length >= opening.marker.length
      ) {
        addFence(match.index);
        opening = undefined;
      }
      continue;
    }

    const start = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!start || (start[1].startsWith('`') && start[2].includes('`'))) {
      continue;
    }
    const info = start[2].trim();
    const [language = '', ...metaTokens] = info.split(whitespacePattern);
    opening = {
      codeStart: match.index + match[0].length,
      language: language.toLowerCase(),
      marker: start[1],
      meta: metaTokens.join(' '),
    };
  }

  if (opening) addFence(source.length);

  return fences;
};

export const unwrapTypedExpression = (node) => {
  let value = node;

  while (value && TYPED_WRAPPER_TYPES.has(value.type)) {
    value = value.expression;
  }

  return value;
};

export const getPropertyName = (node) => {
  if (node?.type === 'Identifier') return node.name;
  if (node?.type === 'StringLiteral') return node.value;

  return undefined;
};

export const getMemberPropertyName = (member) =>
  member.computed
    ? member.property?.type === 'StringLiteral'
      ? member.property.value
      : undefined
    : getPropertyName(member.property);

export const readStaticKey = (property) => {
  const { computed, key } = property;

  if (key?.type === 'StringLiteral') return key.value;
  if (key?.type === 'NumericLiteral') return String(key.value);
  if (key?.type === 'Identifier' && !computed) return key.name;

  return undefined;
};

export const getObjectProperty = (node, name) =>
  node?.type === 'ObjectExpression'
    ? node.properties.find(
        (property) =>
          property.type !== 'SpreadElement' &&
          getPropertyName(property.key) === name
      )
    : undefined;

export const getTypeArgCount = (node) =>
  node.typeParameters?.params.length ?? node.typeArguments?.params.length ?? 0;

export const isFunction = (node) =>
  node?.type === 'ArrowFunctionExpression' ||
  node?.type === 'FunctionExpression' ||
  node?.type === 'ObjectMethod';

export const getStaticFunctionResult = (node) => {
  if (!isFunction(node)) return undefined;

  const body = unwrapTypedExpression(node.body);

  if (body?.type !== 'BlockStatement') return body;
  const returns = body.body.filter(
    (statement) => statement.type === 'ReturnStatement'
  );

  return returns.length === 1
    ? unwrapTypedExpression(returns[0].argument)
    : undefined;
};

export const getStaticExpressionPath = (node) => {
  const value = unwrapTypedExpression(node);

  if (value?.type === 'Identifier') return value.name;
  if (
    value?.type !== 'MemberExpression' &&
    value?.type !== 'OptionalMemberExpression'
  ) {
    return undefined;
  }

  const object = getStaticExpressionPath(value.object);
  const property = getMemberPropertyName(value);

  return object && property ? `${object}.${property}` : undefined;
};

export const readMemberCallName = (node) =>
  node?.type === 'CallExpression' &&
  node.callee.type === 'MemberExpression' &&
  !node.callee.computed
    ? getPropertyName(node.callee.property)
    : undefined;

export const readCallChainRootName = (node) => {
  let current = unwrapTypedExpression(node);

  while (current?.type === 'CallExpression') {
    if (current.callee.type === 'Identifier') return current.callee.name;
    if (current.callee.type !== 'MemberExpression' || current.callee.computed) {
      return undefined;
    }

    current = unwrapTypedExpression(current.callee.object);
  }

  return undefined;
};

export const visit = (node, callback, ancestors = []) => {
  if (!node || typeof node !== 'object') return;

  callback(node, ancestors);
  ancestors.push(node);

  for (const key in node) {
    if (SKIPPED_AST_KEYS.has(key)) continue;
    const value = node[key];

    if (Array.isArray(value)) {
      for (const child of value) {
        if (child && typeof child === 'object' && child.type) {
          visit(child, callback, ancestors);
        }
      }
    } else if (value && typeof value === 'object' && value.type) {
      visit(value, callback, ancestors);
    }
  }

  ancestors.pop();
};
